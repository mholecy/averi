import { writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { spawn as nodeSpawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec as defaultExec, ExecError, type ExecFn } from './exec.js';
import { detectXcodeEnv } from './xcode-env.js';
import { formatSeconds } from '../util/duration.js';
import { errorMessage } from '../util/error-message.js';
import { WDA_READY_TIMEOUT_MS } from './types.js';
import {
  FIRST_BUILD_NOTE,
  refusedConnection,
  STATUS_PROBE_TIMEOUT_MS,
  WdaRunner,
  type FetchFn,
  type SpawnFn,
} from './wda-runner.js';

export type { FetchFn, SpawnFn, WdaChild } from './wda-runner.js';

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
 * The tree read lives here, and the typing of what idb cannot type (keys(), on the one WebDriver session averi holds —
 * docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md, the D43 amendment); taps, every
 * other typing and install stay on idb/simctl (plan, decision 4). The runner's life and the port's claim are
 * wda-runner.ts#WdaRunner's (ADR 0046's A154 amendment). Each start opens that session as soon as it answers /status,
 * and only an answer that carries its id is our runner's (OwnStart, ADR 0046's A191 amendment).
 */

const BUILD_TIMEOUT_MS = 600_000;
/**
 * `/wda/activeAppInfo` (activeAppInfo) asks AX which app is active — no tree walk —
 * so a running WDA answers it in the tens of ms (unmeasured: D48's device check).
 * 2 s, not STATUS_PROBE_TIMEOUT_MS's 1 s: the launch's foreground wait (ios-foreground.ts)
 * adds one in-flight ask to its bound at worst, and a loaded host must not turn a slow
 * answer into a "could not check" note.
 */
const ACTIVE_APP_TIMEOUT_MS = 2_000;
/**
 * What WebDriverAgent computes for every node of a JSON `/source` and nothing in averi reads (wda-source.ts#WdaElement):
 * left out, by the names its FBExclusionAttribute constants give them (`focused` is the key `isFocused`). `rect`, which
 * averi reads, is no such attribute and always stays. A WebDriverAgent that knows no exclusion, or not one of these
 * names, sends the key and the parser passes over it. They are 31–38 % of the bytes of the committed raw captures
 * that carry them (ADR 0046).
 */
const UNREAD_ATTRIBUTES = ['frame', 'nativeFrame', 'focused', 'nativeAccessibilityElement', 'minValue', 'maxValue'] as const;
/** The one tree read averi asks: source()'s and quickSourceIfUp's. Errors name it `/source`. */
export const SOURCE_ROUTE = `/source?format=json&excluded_attributes=${UNREAD_ATTRIBUTES.join(',')}`;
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
 * (batch-10's G3 and G4), 2–3 ms on each of 7 starts that opened one (ADR 0046's A216 amendment); 10 s is a wedged
 * runner, not a slow one.
 */
const SESSION_TIMEOUT_MS = 10_000;
/**
 * `/wda/keys`' budget (D43), by the text's length in characters: batch-10's G3 measured ~300 ms + ~16 ms a character
 * (XCTest's 60 characters a second), 967 ms at 40; this gives each part about three times that — 2 s + 50 ms a
 * character, 4 s at 40.
 */
export const keysTimeoutMs = (characters: number): number => 2_000 + 50 * characters;
/**
 * The session each start opens (OwnStart) and a typing is sent on (D43): no software keyboard forced into view, so
 * averi's keyboard readings (the WDA keyboard band, `keyboardDismiss`) are not changed by it — batch-10's G4: the
 * keyboard prefs, the three simulator domains and the sessionless /source unchanged, and `/wda/keys` types with no
 * keyboard shown; on a start that opened it with nothing typed, the keyboard band read off /source is the app's own
 * keyboard frame, and live.ts's k1, k2 and dismissal cases pass on such starts (ADR 0046's A216 amendment).
 */
export const KEYS_SESSION = { capabilities: { alwaysMatch: { forceSimulatorSoftwareKeyboardPresence: false }, firstMatch: [{}] } };
/** types.ts#WDA_READY_TIMEOUT_MS: post-build, the first app-install on the simulator dominates this. */
const READY_TIMEOUT_MS = WDA_READY_TIMEOUT_MS;
/**
 * The pause between two looks for a start's readiness (wda-runner.ts#WdaRunner.awaitReady): at most this is lost once
 * WebDriverAgent answers. Looks never overlap, each has its own budget, and the deadline is a time, not a count; a look
 * at a port nobody listens on yet is one refused local connection.
 */
export const POLL_INTERVAL_MS = 100;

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
 * A start of ours and the WebDriver session it opened (KEYS_SESSION) as soon as it answered /status, while the port was
 * the one it was spawned onto free (wda-runner.ts#WdaRunner.claimFree): `generation` is its number (upGeneration),
 * `sessionId` the id WDA gave the session. WDA stamps the active session's id on every answer, sessionless routes
 * included (FBResponsePayload.m's FBResponseWithStatus: `[FBSession activeSession].identifier`), and a UUID another
 * runner never holds: an answer that carries it came from the runner this start opened it on, whatever number is up by
 * the time it arrives (OwnAnswer).
 */
interface OwnStart {
  readonly generation: number;
  readonly sessionId: string;
}

const defaultSpawn: SpawnFn = (cmd, args, opts) => nodeSpawn(cmd, args, opts);

/**
 * In-process port allocator: sequential from 8100, one port per UDID for the
 * life of the process — two UDIDs in this process never share a default port
 * (an explicit `port` option bypasses the allocator). A hash of the UDID would
 * collide (8100 + hash % 100: ~1 % per pair), and a collision silently
 * delivers the WRONG device's tree. Servers
 * left behind by OTHER processes cannot be solved by allocation; they are
 * caught at probe time instead — see wda-runner.ts#WdaRunner.claimFree.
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
  private readonly derivedDataPath: string;
  private readonly resolvePackage: ((id: string) => string) | undefined;
  /** The runner on our port and our claim on it: spawned, waited for, looked at, drained and stopped there. */
  private readonly runner: WdaRunner;

  private inflight: Promise<void> | undefined;
  /** Set by shutdown(): terminal — unlike stop(), no restart may follow. */
  private shutDown = false;
  /**
   * Bumped by stop(). An in-flight doEnsureRunning captures the value at
   * start and aborts at the next checkpoint when it changed — otherwise a
   * stop() during the minutes-long first build would be followed by a spawn
   * that leaks a WDA for a deselected device. A new ensureRunning() captures
   * the NEW value, so a stopped server can be legitimately restarted.
   */
  private stopEpoch = 0;
  /**
   * The last start of ours to open its session (OwnStart). Kept after that start is no longer up: start numbers never
   * repeat, so ownStart never answers it again.
   */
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
   * Idempotent, single-flight: concurrent callers share one attempt, cleared on settle so a failure may be retried.
   * While a start of ours is up with its session open (ownStart) it returns at once and asks nothing: WDA serves every
   * route on its main queue (FBWebServer.m), so a /status sent behind a request averi gave up on can miss on a healthy
   * server, and a miss here would start a second xcodebuild. Whether that server died is judged by source() alone
   * (sourceAttempt: two probes, one restart). A start up whose session is still being opened is the attempt in flight.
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

  /**
   * Whether WebDriverAgent's build is in DerivedData (an xctestrun under Build/Products), so a start needs no
   * `xcodebuild build-for-testing` — a directory listing, no device call, no process.
   */
  async isBuilt(): Promise<boolean> {
    return (await this.findXctestrun()) !== undefined;
  }

  /**
   * GET SOURCE_ROUTE (sessionless — no WebDriver session needed).
   * Returns the raw WDA envelope `{ value: <root element>, sessionId }`;
   * wda-source.ts#parseWdaSourceValue unwraps it, so callers pass it as-is. Sent only while a start of ours is up
   * (ownStart), else it fails (notUp) with nothing sent; an answer that does not carry that start's session id is not
   * our runner's and is refused (ownAnswer), whenever it arrives.
   */
  async source(): Promise<unknown> {
    return this.sourceAttempt(false);
  }

  /**
   * Which start of OUR WebDriverAgent is up now, without asking it — or undefined when none is: a start of ours reached
   * /status and its xcodebuild has neither exited nor been stopped since (stop() and shutdown() stop it, and so do a
   * stranger answering a look at the port and an answer without the session the start opened, ownAnswer, so no route
   * is sent there after it — keys()' and source()'s included, which ask this through ownStart just before they send —
   * and the next start's claim only asks its /status and refuses the port; a restart is up again only once its own
   * start reached /status, under a new number, a moment before its session is open: openSession) —
   * wda-runner.ts#WdaRunner.upGeneration. No device call — what the launch's foreground wait asks
   * before activeAppInfo, so a launch never starts WDA; the number lets it remember a failed ask for one child's life.
   * A runner that died inside the simulator while xcodebuild lives on still reads as up, and ensureRunning returns at
   * once on it: activeAppInfo and keys() then fail naming the port and the log, and source() restarts it once.
   */
  upGeneration(): number | undefined {
    return this.runner.upGeneration();
  }

  /**
   * GET /wda/activeAppInfo (sessionless): the app WDA's sessionless reads
   * read — FBCustomCommands.m answers it with the same
   * `request.session.activeApplication ?: fb_activeApplication` as /source,
   * so it names the app the next /source walks, without walking it.
   * Returns the raw envelope `{ value: { pid, bundleId, name, … } }`.
   * NEVER starts WDA (no ensureRunning) and never restarts it: one request
   * under ACTIVE_APP_TIMEOUT_MS; a refusal, a timeout or an HTTP error
   * fails naming the port and the log, like source(). With no start up
   * (upGeneration), it fails (notUp) with nothing sent — no answer could be
   * told ours (ADR 0046's A224 amendment). The answer must carry the session
   * that start opened (ownStart), or it is refused and the start given up
   * (ownAnswer), as source()'s is, so every answer returned has been checked.
   * A start up whose session is still being opened is waited for (the attempt
   * in flight, openSession's own budget) and asked once it is open — never
   * asked before (ADR 0046's A217 amendment); a start that does not keep it
   * fails (notUp), nothing sent.
   */
  async activeAppInfo(): Promise<unknown> {
    if (this.upGeneration() === undefined) throw this.notUp('/wda/activeAppInfo was not sent');
    if (this.ownStart() === undefined) await this.inflight?.catch(() => undefined);
    // Nothing async between this and the GET: a look, a stop or an exit may land while the session opens.
    const start = this.ownStart();
    if (start === undefined) throw this.notUp('/wda/activeAppInfo was not sent');
    return this.ownAnswer(start, '/wda/activeAppInfo', await this.askOnce('/wda/activeAppInfo', ACTIVE_APP_TIMEOUT_MS));
  }

  /**
   * GET SOURCE_ROUTE ONCE, under the short SYSTEM_ALERT_SOURCE_TIMEOUT_MS, and only from a WDA of ours that is
   * up with its session open (ownStart) — undefined, with no call, when none is (D54: the read of a deep link's wait at
   * its bound); an answer that does not carry that session's id is refused (ownAnswer).
   * Unlike source(), it NEVER starts WDA (no ensureRunning), never probes /status and never restarts it: the read is
   * an aid to a reply, and a WDA that cannot answer it in time is left as it is — a refusal, a timeout or an HTTP
   * error fails naming the port and the log, as activeAppInfo's do. An answer without the session is not a failure of
   * our WDA but another's answer: that start is given up (its xcodebuild killed), as source() gives it up.
   */
  async quickSourceIfUp(): Promise<unknown> {
    const start = this.ownStart();
    if (start === undefined) return undefined;
    return this.ownAnswer(start, '/source', await this.askOnce(SOURCE_ROUTE, SYSTEM_ALERT_SOURCE_TIMEOUT_MS, '/source'));
  }

  /**
   * Types `text` into whatever holds keyboard focus: `POST /session/:id/wda/keys` (D43, WDA 16.1.7's FBTypeText — no
   * element, no focus check, like `idb ui text`; it returns once the events are delivered, batch-10's G1: 20/20 whole on
   * the read right after). Starts WDA when it is not up (ensureRunning), then sends on the session that start opened.
   * - It is sent only while that start is still up (ownStart); otherwise it fails saying nothing was typed (notUp): a
   *   stranger answered a look meanwhile, or the start was stopped or its xcodebuild exited. Nothing looks at the port
   *   before the POST, so this narrows that window and does not close it (ADR 0046's A179 amendment); what answers then
   *   is told by the session (below).
   * - A lost session — HTTP 404 or "invalid session id": what answers the port does not hold the session the start
   *   opened, so it is not our runner, or another client replaced the session there. Nothing was typed; the start is
   *   given up (disown) and it fails saying so. It is not made again: a session made on whatever answers would tie
   *   nothing to our runner (ADR 0046's A191 amendment).
   * - A success that does not carry the session's id is not our runner's (ownAnswer): refused the same way.
   * - A request that did not complete (its budget, keysTimeoutMs, ran out, or the connection went) is NEVER sent again:
   *   it may have typed part of the text, and a retry could type it twice. It fails saying so.
   * - A refused connection sent nothing: it fails saying nothing was typed and that WebDriverAgent does not answer.
   *   Nothing restarts it here; the next read does, once (source()).
   * - Any other error answer fails with its status and WDA's error alone — not WDA's message, which may hold the value
   *   (a credential, perhaps) — naming the port and the log, as askOnce does.
   */
  async keys(text: string): Promise<void> {
    await this.ensureRunning();
    // Nothing async between this and the POST: a look, a stop or an exit may land after ensureRunning answered.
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

  /**
   * The start of ours that is up with its session open, or undefined: up (upGeneration) and the last start to open its
   * session (own). Undefined while an up start's session is still being opened.
   */
  private ownStart(): OwnStart | undefined {
    const generation = this.upGeneration();
    return generation !== undefined && this.own?.generation === generation ? this.own : undefined;
  }

  /**
   * Opens the session of the start that just came up (OwnStart), before ensureRunning resolves: KEYS_SESSION, a
   * `POST /session`, asked once more if it fails while the start is still up (the runner answered /status a moment
   * ago, and the POST types nothing). A session that still cannot be opened fails the start, its runner killed and its
   * port drained (it is ours), so no start is up without one. A stop meanwhile fails it as stopped (`checkpoint`); a
   * start given up or replaced meanwhile fails it as no longer up, and nothing of the start up then is drained.
   */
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

  /**
   * `body`, an answer to `route` sent on `start`, when it carries that start's session id (OwnStart): our runner's.
   * Any other — another session's id, none (another WebDriverAgent with no session, a server that is not
   * WebDriverAgent), or not an envelope — is not, and is refused: that start is given up (disown) and nothing of it is
   * used.
   */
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

  /**
   * Gives `start` up while it is still the one up: what answers its port is not its runner. Our xcodebuild is killed
   * and the port is not drained (wda-runner.ts#WdaRunner.disown): what listens there may be another's.
   */
  private disown(start: OwnStart): void {
    if (this.ownStart() === start) this.runner.disown();
  }

  /** The tail of a refusal that gave a start up (ownAnswer, keys()' lost session). */
  private givenUp(): string {
    return (
      'That start of WebDriverAgent is given up; the next call starts one once the port is free, or names what holds ' +
        'it. ' +
      `xcodebuild log: ${this.logPath}`
    );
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
    // A look that met a stranger, a stop or an exit may land after ensureRunning answered; nothing async follows.
    const start = this.ownStart();
    if (start === undefined) throw this.notUp('/source was not sent');
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.request(SOURCE_ROUTE, SOURCE_TIMEOUT_MS);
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
      // once, here: the child is OURS (adoption is refused in
      // wda-runner.ts#WdaRunner.claimFree), so killing it costs nobody else a server.
      // Two probes: STATUS_PROBE_TIMEOUT_MS is 1 s, and the loaded host this
      // path exists for can make a healthy WDA miss one — a single miss must
      // not turn a slow server into a killed one. Their limit: WDA serves every
      // route on its main queue (FBWebServer.m), and the /source given up on is
      // still being walked there, so both probes wait behind it. A walk that
      // ends within their 2 s reads as alive; one that runs on past them reads
      // as dead and is restarted. A stranger answering (our runner died and
      // something else took the port) is disowned by the look itself, which
      // kills our xcodebuild there: nothing reads as up from then on, and the
      // restart's claim refuses the port (ADR 0046's A173 amendment).
      const answersAsWda = async (): Promise<boolean> => (await this.runner.look(STATUS_PROBE_TIMEOUT_MS)).kind === 'wda';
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

  /**
   * The process-shutdown form of stop(): stop, then drain the port (wda-runner.ts#WdaRunner.drain) when a start of
   * ours spawned onto it — a start that failed included, whose xcodebuild is already gone. Terminal: no ensureRunning
   * may follow.
   */
  async shutdown(): Promise<void> {
    this.shutDown = true;
    this.stop();
    await this.runner.drain();
  }

  /**
   * Sync teardown: signal and unhook, without waiting, and a restart may
   * follow — unlike shutdown(), which is terminal and also verifies the port
   * went free. Tolerates not-running.
   */
  stop(): void {
    this.stopEpoch++;
    this.inflight = undefined;
    this.runner.stop();
  }

  /**
   * A request not sent, or a session not kept (openSession), because the start it was for is no longer up: `lead` says
   * what. Its causes are the ones wda-runner.ts#WdaRunner.awaitReady names for a start given up, and ownAnswer's.
   */
  private notUp(lead: string): Error {
    return new Error(
      `WDA ${lead}: the start of WebDriverAgent it was meant for is no longer up on port ${this.port} (udid ` +
        `${this.udid}) — a server that is not WebDriverAgent answered there, an answer did not carry the session the ` +
        `start opened, or the start was stopped or its xcodebuild exited; the next call uses the start of ours that ` +
        `is up, starts one, or names what holds the port. xcodebuild log: ${this.logPath}`,
    );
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
    await this.runner.whenDrained();
    assertNotStopped();
    // A port that is not free is refused before any build (wda-runner.ts#WdaRunner.claimFree never drains); it is
    // asked again just before the spawn.
    await this.runner.claimFree();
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
    // A first build takes minutes: the port is asked again just before the spawn, and assertNotStopped is the last
    // checkpoint before it — nothing async in between.
    const spawn = await this.runner.spawnOntoFreePort(xctestrun, env, assertNotStopped);
    await this.runner.awaitReady(spawn, assertNotStopped);
    await this.openSession(assertNotStopped);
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
}
